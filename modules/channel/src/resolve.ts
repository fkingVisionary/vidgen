import { HISTORY_ECONOMICS_PROFILE, SCRIPT_STYLE_PROFILES, formatOf, type AutonomyLevel, type ChannelFormat, type ChannelGuideRef, type ChannelProfile, type ChannelStyleGuideContent, type ProjectChannelGuideView, type ScriptStyleProfile } from '@docengine/core';
import type { ChannelStyleGuide, Database, Prisma, Tx } from '@docengine/database';
import { ChannelConfigError, notFound } from './errors.ts';
import { guideContent } from './guide.ts';

/**
 * The one place a production's channel configuration is resolved. A project
 * bound to a channel is pinned to the guide version that was the channel's
 * newest when it was bound, and every stage reads that version (its script
 * style, rules, visual style and profile) until someone adopts a newer one:
 * a guide edit never changes work in progress, and a finished video names
 * the version it was made with. A project bound before pinning existed is
 * not pinned and reads the channel's newest version, as it always did; a
 * project in no channel reads the defaults (History & Economics as made
 * before profiles). Nothing here falls back silently: a version that cannot
 * be read, a pin to another channel's guide or an unknown format is an error
 * naming the project.
 */

type Db = Database | Tx;
const isClient = (db: Db): db is Database => '$transaction' in db;
const inTx = <T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> => (isClient(db) ? db.$transaction(fn) : fn(db));
const json = (v: unknown) => v as Prisma.InputJsonValue;

/** ProjectEvent types of this package (listed with the others in the pipeline's EVENT). */
export const CHANNEL_GUIDE_EVENTS = {
  /** A project bound to a channel was pinned to the channel's newest guide version. */
  PINNED: 'CHANNEL_GUIDE_PINNED',
  /** A person moved a project to its channel's newest guide version. */
  ADOPTED: 'CHANNEL_GUIDE_ADOPTED',
} as const;

/** The channel's operational settings, as a production reads them. */
export interface ResolvedChannel {
  id: string;
  slug: string;
  name: string;
  niche: string | null;
  autonomyLevel: AutonomyLevel;
  voiceProfileFamilyId: string | null;
  targetMinutesMin: number;
  targetMinutesMax: number;
}

export interface ResolvedGuide {
  id: string;
  version: number;
  content: ChannelStyleGuideContent;
}

/** Everything a stage needs to know about the channel a production is made for. */
export interface ChannelConfig {
  /** Null: the project belongs to no channel. */
  channel: ResolvedChannel | null;
  /** The guide version read (null: no channel, or a channel without a guide). */
  guide: ResolvedGuide | null;
  /** The guide's profile; the defaults without a guide. */
  profile: ChannelProfile;
  /** The production's format: the project's, else the profile's default. */
  format: ChannelFormat;
  /** True: `guide` is the version the project is pinned to; false: the channel's newest (not pinned), or none. */
  pinned: boolean;
}

/** The script style of a configuration: its guide's (validated when the guide was read); without a guide, DOCUMENTARY (the pipeline as it was). */
export function configScriptStyle(config: Pick<ChannelConfig, 'guide'>): ScriptStyleProfile {
  return SCRIPT_STYLE_PROFILES[config.guide?.content.scriptStyle ?? 'DOCUMENTARY'];
}

const channelSelect = { id: true, slug: true, name: true, niche: true, autonomyLevel: true, voiceProfileFamilyId: true, targetMinutesMin: true, targetMinutesMax: true } as const;
const newestGuide = (db: Db, channelId: string) => db.channelStyleGuide.findFirst({ where: { channelId }, orderBy: { version: 'desc' } });

/** A format key that the profile does not have is an error naming who asked for it, never the default format. */
function formatFor(profile: ChannelProfile, key: string | null, who: string): ChannelFormat {
  if (key !== null && !profile.editorial.formats.some((f) => f.key === key)) throw new ChannelConfigError(`${who}: its format "${key}" is not one of the guide's formats (${profile.editorial.formats.map((f) => f.key).join(', ')})`);
  return formatOf(profile, key);
}

function configOf(channel: ResolvedChannel, row: ChannelStyleGuide | null, formatKey: string | null, pinned: boolean, who: string): ChannelConfig {
  const guide = row ? { id: row.id, version: row.version, content: guideContent(row) } : null;
  const profile = guide?.content.profile ?? HISTORY_ECONOMICS_PROFILE;
  return { channel, guide, profile, format: formatFor(profile, formatKey, who), pinned };
}

/**
 * A project's channel configuration: its channel, the guide version it is
 * pinned to (else the channel's newest), that version's profile and the
 * project's format. Every stage that reads a channel guide for a project
 * reads it here.
 */
export async function resolveChannelConfig(db: Db, projectId: string): Promise<ChannelConfig> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { slug: true, channelGuideId: true, format: true, channel: { select: channelSelect } } });
  if (!project) throw notFound('Project', projectId);
  const who = `Project ${project.slug}`;
  if (!project.channel) {
    if (project.channelGuideId) throw new ChannelConfigError(`${who} is pinned to a channel guide version but belongs to no channel`);
    return { channel: null, guide: null, profile: HISTORY_ECONOMICS_PROFILE, format: formatFor(HISTORY_ECONOMICS_PROFILE, project.format, who), pinned: false };
  }
  if (project.channelGuideId) {
    const row = await db.channelStyleGuide.findUnique({ where: { id: project.channelGuideId } });
    if (!row || row.channelId !== project.channel.id) throw new ChannelConfigError(`${who} is pinned to a guide version that is not one of ${project.channel.name}'s`);
    return configOf(project.channel, row, project.format, true, who);
  }
  return configOf(project.channel, await newestGuide(db, project.channel.id), project.format, false, who);
}

/**
 * A channel's configuration outside any production: its newest guide version,
 * or the version named (which must be the channel's). The Ideas agent pitches
 * for the channel as it is now; an idea's project is pinned when it starts.
 */
export async function channelConfigById(db: Db, channelId: string, guideId?: string): Promise<ChannelConfig> {
  const channel = await db.channel.findUnique({ where: { id: channelId }, select: channelSelect });
  if (!channel) throw notFound('Channel', channelId);
  const row = guideId === undefined ? await newestGuide(db, channelId) : await db.channelStyleGuide.findUnique({ where: { id: guideId } });
  if (guideId !== undefined && (!row || row.channelId !== channelId)) throw new ChannelConfigError(`Guide version ${guideId} is not one of ${channel.name}'s`);
  return configOf(channel, row, null, guideId !== undefined, `Channel ${channel.slug}`);
}

/**
 * Pins a project to its channel's newest guide version; a project in no
 * channel is unpinned. Called when a project is bound to a channel (moving
 * an already bound project on is adoptLatestGuide's job). Runs in `tx` when
 * given (the binding's own transaction), else on `db`. Returns the version
 * pinned (null: no channel, or a channel without a guide).
 */
export async function pinProjectGuide(db: Db, projectId: string, tx?: Tx): Promise<ChannelGuideRef | null> {
  const run = tx ?? db;
  const project = await run.project.findUnique({ where: { id: projectId }, select: { channelGuideId: true, channel: { select: { id: true, slug: true, name: true } } } });
  if (!project) throw notFound('Project', projectId);
  const newest = project.channel ? await run.channelStyleGuide.findFirst({ where: { channelId: project.channel.id }, orderBy: { version: 'desc' }, select: { id: true, version: true } }) : null;
  if (project.channelGuideId !== (newest?.id ?? null)) {
    await run.project.update({ where: { id: projectId }, data: { channelGuideId: newest?.id ?? null } });
    if (newest && project.channel) {
      await run.projectEvent.create({
        data: { projectId, type: CHANNEL_GUIDE_EVENTS.PINNED, message: `Made with ${project.channel.name}'s guide v${newest.version} (pinned when the channel was set)`, data: json({ channel: project.channel.slug, guideId: newest.id, version: newest.version }) },
      });
    }
  }
  return newest ? { id: newest.id, version: newest.version } : null;
}

export interface AdoptedGuide {
  /** The version the project was pinned to before (null: it was not pinned). */
  previous: ChannelGuideRef | null;
  guide: ChannelGuideRef;
  /** False: the project was already pinned to the newest version (nothing changed, nothing recorded). */
  changed: boolean;
}

/**
 * Moves a project to its channel's newest guide version: the only way a
 * pinned project's guide changes. The newest version must be readable and
 * have the project's format; the move is a project event naming who made it.
 * The work already made keeps the version it records; what is made from now
 * on reads the new one.
 */
export async function adoptLatestGuide(db: Db, projectId: string, actor: string): Promise<AdoptedGuide> {
  return inTx(db, async (tx) => {
    // The project's row lock: a binding or another adoption of the same project waits for this one.
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM projects WHERE id = ${projectId}::uuid FOR UPDATE`;
    if (!locked.length) throw notFound('Project', projectId);
    const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { slug: true, format: true, channelGuide: { select: { id: true, version: true } }, channel: { select: { id: true, slug: true, name: true } } } });
    if (!project.channel) throw new ChannelConfigError(`Project ${project.slug} is in no channel: it has no guide to adopt`);
    const newest = await newestGuide(tx, project.channel.id);
    if (!newest) throw new ChannelConfigError(`Channel ${project.channel.slug} has no style guide`);
    const previous = project.channelGuide;
    const guide = { id: newest.id, version: newest.version };
    if (previous?.id === newest.id) return { previous, guide, changed: false };
    formatFor(guideContent(newest).profile, project.format, `Project ${project.slug} cannot adopt ${project.channel.name}'s guide v${newest.version}`);
    await tx.project.update({ where: { id: projectId }, data: { channelGuideId: newest.id } });
    await tx.projectEvent.create({
      data: {
        projectId,
        type: CHANNEL_GUIDE_EVENTS.ADOPTED,
        message: previous ? `Moved from ${project.channel.name}'s guide v${previous.version} to v${newest.version}` : `Pinned to ${project.channel.name}'s guide v${newest.version} (it read the newest version until now)`,
        data: json({ actor, channel: project.channel.slug, from: previous, to: guide }),
      },
    });
    return { previous, guide, changed: true };
  });
}

/** Where a project stands with its channel's guide versions: pinned, read, newest, and whether adopting would change anything. */
export async function projectGuideStatus(db: Db, projectId: string): Promise<ProjectChannelGuideView> {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { channelGuide: { select: { id: true, version: true } }, channel: { select: { id: true, slug: true, name: true } } } });
  if (!project) throw notFound('Project', projectId);
  const latest = project.channel ? await db.channelStyleGuide.findFirst({ where: { channelId: project.channel.id }, orderBy: { version: 'desc' }, select: { id: true, version: true } }) : null;
  const pinned = project.channelGuide;
  return { projectId, channel: project.channel, pinned, effective: pinned ?? latest, latest, adoptable: latest !== null && pinned?.id !== latest.id };
}
